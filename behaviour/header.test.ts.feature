Feature: Monitor header

  @UC-MONITOR-7
  Scenario: I change traffic controls
    When I change traffic controls
    Then the header requests the selected settings

  @UC-MONITOR-8
  Scenario: I change chart type
    When I change chart type
    Then the selected chart style applies
